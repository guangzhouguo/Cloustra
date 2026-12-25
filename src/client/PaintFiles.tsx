import {interfaceLanguage, uiText} from './language';
import {readCollectionWindow} from './collection-pages';
import {useEffect,useRef,useState} from 'react';
import type {SessionPage} from '../shared/types';
import type {UwDocument} from '../shared/uw-documents';
import type {PaintComputerPage,PaintComputerEntry,PaintSource,PaintLibraryEntry} from '../shared/paint';
import {MAX_PAINT_BYTES,isRegionFilename,isPaintFilename} from '../shared/paint';
import {apiFile,apiGet,apiPost,errorText,removePaintWork,uploadPaintWork} from './api';
import type {PaintLibrary,PaintWork} from './paint-library';
import {initialApplicationSession} from './application-routing';
import {documentBase,validateDocument} from './uw-document-client';
import {groupMagicSpace,validateMagicSpace} from './magic-space-client';
import {Icon} from './icons';

type PaintOpenCallbacks={onOpen:(file:File,source?:PaintSource,entry?:PaintLibraryEntry)=>boolean;onLocalOpen?:(file:File,id:string)=>boolean;onRegion:(source:PaintSource)=>void;onClose:()=>void};
export type PaintSelection={kind:'computer';path:string}|{kind:'space';entry:PaintLibraryEntry}|{kind:'session';threadId:string;document:UwDocument}|{kind:'device';id:string};
/** Opening preserves each source's ownership; only computer files auto-register in PS. */
export async function openPaintSelection(selection:PaintSelection,{canOpen,regionMode,library,signal,onOpen,onLocalOpen,onRegion,onClose}:PaintOpenCallbacks&{canOpen:boolean;regionMode:boolean;library:Pick<PaintLibrary,'file'>;signal:AbortSignal}):Promise<void>{
 if(!canOpen)return;signal.throwIfAborted();
 if(selection.kind==='device'){
  const file=await library.file(selection.id);signal.throwIfAborted();if(!file)throw Error('此设备作品暂不可用。');
  if(onLocalOpen?onLocalOpen(file,selection.id):onOpen(file))onClose();return;
 }
 let name:string,source:PaintSource,url:string,entry:PaintLibraryEntry|undefined;
 if(selection.kind==='session'){
  const doc=validateDocument(selection.document,selection.threadId);
  if(!isPaintFilename(doc.name))throw Error('请选择图片或绘画文件。');
  name=doc.name;source={threadId:doc.threadId,documentId:doc.id,revision:doc.revision};
  url=doc.kind==='image'?`${documentBase(doc.threadId,doc.id)}/download?revision=${doc.revision}`:`${documentBase(doc.threadId,doc.id)}/original/download`;
 }else{
  entry=selection.kind==='computer'?await apiPost<PaintLibraryEntry>('/api/paint/library/open',{path:selection.path,...(regionMode&&/\.(psd|psb)$/i.test(selection.path)?{layered:true}:{})},30000):selection.entry;
  signal.throwIfAborted();name=entry.name;source=entry.source;
  url=entry.downloadUrl+(entry.downloadUrl.includes('?')?'&':'?')+'revision='+entry.revision;
 }
 if(entry?.layered||regionMode&&isRegionFilename(name)){onRegion(source);onClose();return;}
 const blob=await apiFile(url,signal);signal.throwIfAborted();
 if(onOpen(new File([blob],name,{type:blob.type}),source,entry))onClose();
}

export function PaintFiles({canOpen,library,onOpen,onLocalOpen,onRegion,onDevice,onClose}:PaintOpenCallbacks&{canOpen:boolean;library:PaintLibrary;onDevice:()=>void}){
 const [regionMode,setRegionMode]=useState(true),[tab,setTab]=useState<'magic'|'computer'|'session'>('magic');
 const [items,setItems]=useState<PaintLibraryEntry[]>([]),[legacy,setLegacy]=useState<PaintWork[]>([]),[showLegacy,setShowLegacy]=useState(false);
 const [thread,setThread]=useState(()=>initialApplicationSession('codex')??''),[search,setSearch]=useState(''),[sessions,setSessions]=useState<SessionPage['items']>([]),[documents,setDocuments]=useState<UwDocument[]>([]);
 const [path,setPath]=useState(''),[pathInput,setPathInput]=useState(''),[offset,setOffset]=useState(0),[page,setPage]=useState<PaintComputerPage|null>(null);
 const [loading,setLoading]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(''),[refresh,setRefresh]=useState(0);
 const libraryPages=useRef(1),documentPages=useRef(1);const [moreLibrary,setMoreLibrary]=useState(false),[moreDocuments,setMoreDocuments]=useState(false);
 useEffect(()=>{documentPages.current=1;setMoreDocuments(false);setDocuments([]);},[thread]);
 const transfer=useRef<AbortController|null>(null),pending=useRef(false);
 useEffect(()=>()=>transfer.current?.abort(),[]);
 useEffect(()=>{
  if(tab!=='magic')return;const ctrl=new AbortController();setLoading(true);
  const load=()=>readCollectionWindow<PaintLibraryEntry>('/api/paint/library',libraryPages.current,ctrl.signal).then(result=>{if(!ctrl.signal.aborted){setItems(result.items);setMoreLibrary(!!result.nextCursor);setError('');}}).catch(e=>{if(!ctrl.signal.aborted)setError(errorText(e));}).finally(()=>{if(!ctrl.signal.aborted)setLoading(false);});
  void load();const timer=setInterval(()=>{if(!pending.current)void load();},10000);return()=>{ctrl.abort();clearInterval(timer);};
 },[tab,refresh]);
 useEffect(()=>{if(showLegacy)void library.list().then(setLegacy).catch(e=>setError(errorText(e)));},[showLegacy,library]);
 useEffect(()=>{
  if(tab!=='session')return;const ctrl=new AbortController();
  const timer=setTimeout(()=>{void apiGet<SessionPage>(`/api/apps/codex/sessions?search=${encodeURIComponent(search)}&offset=0&limit=100&archived=false`,ctrl.signal).then(result=>{if(!ctrl.signal.aborted)setSessions(result.items);}).catch(e=>{if(!ctrl.signal.aborted)setError(errorText(e));});},200);
  return()=>{clearTimeout(timer);ctrl.abort();};
 },[tab,search]);
 useEffect(()=>{
  if(tab!=='session')return;setError('');setLoading(false);if(!thread)return;
  const ctrl=new AbortController();setLoading(true);
  void readCollectionWindow<UwDocument>(documentBase(thread),documentPages.current,ctrl.signal).then(result=>{if(!ctrl.signal.aborted){setDocuments(groupMagicSpace(validateMagicSpace(result,thread)).map(group=>group.latest).filter(doc=>isPaintFilename(doc.name)));setMoreDocuments(!!result.nextCursor);}}).catch(e=>{if(!ctrl.signal.aborted)setError(errorText(e));}).finally(()=>{if(!ctrl.signal.aborted)setLoading(false);});
  return()=>ctrl.abort();
 },[tab,thread,refresh]);
 useEffect(()=>{
  if(tab!=='computer')return;const ctrl=new AbortController();setLoading(true);setError('');
  void apiGet<PaintComputerPage>(`/api/paint/files?offset=${offset}${path?'&path='+encodeURIComponent(path):''}`,ctrl.signal).then(result=>{
   if(ctrl.signal.aborted)return;setPage(previous=>offset&&previous?.path===result.path?{...result,items:[...previous.items,...result.items]}:result);setPathInput(result.path);
  }).catch(e=>{if(!ctrl.signal.aborted)setError(errorText(e));}).finally(()=>{if(!ctrl.signal.aborted)setLoading(false);});return()=>ctrl.abort();
 },[tab,path,offset,refresh]);
 const navigate=(next:string)=>{setPage(null);setPath(next);setOffset(0);setRefresh(v=>v+1);};
 const run=async(name:string,action:(signal:AbortSignal)=>Promise<void>)=>{
  if(pending.current)return;const ctrl=new AbortController();transfer.current=ctrl;pending.current=true;setBusy(name);setError('');
  try{await action(ctrl.signal);}catch(e){if(!ctrl.signal.aborted)setError(errorText(e));}finally{pending.current=false;if(!ctrl.signal.aborted)setBusy('');}
 };
 const choose=(selection:PaintSelection,signal:AbortSignal)=>openPaintSelection(selection,{canOpen,regionMode,library,signal,onOpen,onLocalOpen,onRegion,onClose});
 const openComputer=(entry:PaintComputerEntry)=>entry.directory?navigate(entry.path):void run(entry.name,signal=>choose({kind:'computer',path:entry.path},signal));
 const importLegacy=(item:PaintWork)=>void run(item.name,async signal=>{
  const file=await library.file(item.id);if(!file)throw Error('此本机文件暂不可用。');
  await uploadPaintWork(file,undefined,signal);setRefresh(v=>v+1);
 });
 return <aside className="paint-works paint-files" aria-label={uiText('PS M 空间')}><header><strong>{uiText('PS · M 空间')}</strong><button type="button" aria-label={uiText('关闭文件选择')} onClick={onClose}><Icon name="close"/></button></header>
  <nav className="paint-source-tabs" aria-label={uiText('文件来源')}><button type="button" disabled={!!busy} aria-pressed={tab==='magic'} onClick={()=>setTab('magic')}>{uiText('M 空间')}</button><button type="button" disabled={!!busy} aria-pressed={tab==='computer'} onClick={()=>setTab('computer')}>{uiText('电脑文件')}</button><button type="button" disabled={!!busy||!canOpen} onClick={onDevice}>{uiText('当前设备')}</button><button type="button" disabled={!!busy} aria-pressed={tab==='session'} onClick={()=>setTab('session')}>{uiText('会话 M')}</button></nav>
  <label className="paint-region-toggle"><input type="checkbox" disabled={!!busy} checked={regionMode} onChange={e=>setRegionMode(e.target.checked)}/>{uiText('图片使用总览与局部高清')}</label>
  {tab==='magic'?<><p>{uiText('此电脑的 PS 作品，各设备共用。局部绘画自动更新同一张总图。')}</p>
    <ul>{items.map(entry=><li key={entry.id} data-paint-id={entry.id}><button type="button" className="paint-work-open" disabled={!canOpen||!!busy||entry.unavailable} onClick={()=>void run(entry.name,signal=>choose({kind:'space',entry},signal))}><Icon name="file"/><span><strong>{entry.name}</strong><small>{entry.unavailable?uiText('原文件暂不可用'):entry.width&&entry.height?`${entry.width} × ${entry.height}`:entry.format.toUpperCase()} · {new Date(entry.updatedAt).toLocaleString(interfaceLanguage())}</small></span></button><div className="paint-work-actions"><button type="button" disabled={!!busy} onClick={()=>void run(entry.name,async()=>{await removePaintWork(entry.id);setItems(rows=>rows.filter(row=>row.id!==entry.id));})}>{uiText('移出')}</button></div></li>)}</ul>
    {!loading&&!items.length&&<p className="paint-works-empty">{uiText('从电脑打开图片，或将此设备作品加入这里。')}</p>}
  </>:tab==='session'?<>
    <div className="paint-source-controls"><input aria-label={uiText('搜索会话 M')} placeholder={uiText('搜索会话')} disabled={!!busy} value={search} onChange={event=>setSearch(event.target.value)}/><select aria-label={uiText('选择会话 M')} disabled={!!busy} value={thread} onChange={event=>setThread(event.target.value)}><option value="">{uiText('选择会话')}</option>{thread&&!sessions.some(session=>session.id===thread)&&<option value={thread}>{uiText('最近使用的会话')}</option>}{sessions.map(session=><option key={session.id} value={session.id}>{session.title}</option>)}</select></div>
    <ul>{documents.map(doc=><li key={doc.id}><button type="button" className="paint-work-open" disabled={!canOpen||!!busy} onClick={()=>void run(doc.name,signal=>choose({kind:'session',threadId:thread,document:doc},signal))}><Icon name="file"/><span><strong>{doc.name}</strong><small>{doc.revision?uiText('版本 {0}', doc.revision):uiText('原文件')}</small></span></button></li>)}</ul>
    {!loading&&!documents.length&&<p className="paint-works-empty">{thread?uiText('此会话 M 中还没有图片或绘画文件。'):uiText('请选择要读取的会话 M。')}</p>}
  </>:<>
    <form className="paint-source-path" onSubmit={e=>{e.preventDefault();navigate(pathInput.trim());}}><button type="button" aria-label={uiText('回到电脑主目录')} onClick={()=>navigate('')}><Icon name="computer"/></button><input aria-label={uiText('电脑文件夹路径')} value={pathInput} onChange={e=>setPathInput(e.target.value)} placeholder={uiText('文件夹路径')} autoCapitalize="none" autoCorrect="off"/><button type="submit">{uiText('前往')}</button></form>
    {page?.parent&&<button type="button" className="paint-parent" onClick={()=>navigate(page.parent!)}>{uiText('‹ 上一级')}</button>}
    <ul>{page?.items.map(entry=><li key={entry.path}><button type="button" className="paint-work-open" disabled={!!busy||!entry.directory&&(!canOpen||!entry.size||entry.size>MAX_PAINT_BYTES&&!(regionMode&&(isRegionFilename(entry.name)||/\.(psd|psb)$/i.test(entry.name))))} onClick={()=>openComputer(entry)}><Icon name={entry.directory?'folder':'file'}/><span><strong>{entry.name}</strong><small>{entry.directory?uiText('文件夹'):`${((entry.size??0)/1024/1024).toFixed(1)} MB${entry.size!>MAX_PAINT_BYTES?uiText(' · 局部高清'):''}`}</small></span>{entry.directory&&<Icon name="chevron" size={14}/>}</button></li>)}</ul>
    {page?.nextOffset!==null&&page?.nextOffset!==undefined&&<button type="button" className="paint-parent" disabled={loading} onClick={()=>setOffset(page.nextOffset!)}>{uiText('更多文件')}</button>}
    {!loading&&page&&!page.items.length&&<p className="paint-works-empty">{uiText('此文件夹没有图片或绘画文件。')}</p>}
  </>}
  <details className="paint-legacy" onToggle={event=>setShowLegacy(event.currentTarget.open)}><summary>{uiText('此设备作品')}</summary><p>{uiText('保留在此浏览器，可继续编辑，或按需加入 PS 空间。')}</p>{legacy.map(item=><div key={item.id}><span title={item.name}>{item.name}</span><button type="button" disabled={!!busy||!canOpen} onClick={()=>void run(item.name,signal=>choose({kind:'device',id:item.id},signal))}>{uiText('打开')}</button><button type="button" disabled={!!busy} onClick={()=>importLegacy(item)}>{uiText('加入 PS')}</button></div>)}</details>
  {(loading||busy)&&<p className="paint-source-progress" role="status"><span className="paint-spinner"/>{busy?uiText('正在打开 {0}', busy):uiText('正在读取…')}</p>}
  {error&&<p role="alert" className="paint-error">{uiText(error)}<button type="button" onClick={()=>setRefresh(v=>v+1)}>{uiText('重试')}</button></p>}
 {((tab==='magic'&&moreLibrary)||(tab==='session'&&moreDocuments))&&<button type="button" disabled={loading||!!busy} onClick={()=>{if(tab==='magic')libraryPages.current++;else documentPages.current++;setRefresh(value=>value+1);}}>{uiText('加载更多文件')}</button>}</aside>;
}
